page 71011 "Parcel List"
{
    PageType = List;
    SourceTable = Parcel;
    Editable = false;

    layout
    {
        area(Content)
        {
            repeater(Group)
            {
                field("Tracking No."; Rec."Tracking No.") { }
            }
        }
    }
}
